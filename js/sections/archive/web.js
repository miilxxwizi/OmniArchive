/* OmniArchive · Архив — офлайн-копии страниц.
 *
 * savePage: ссылка → статья (очищенный HTML, текст и картинки в media архива), закладка (если
 * статьи на странице нет — название, описание, обложка), картинка или файл (если по ссылке файл).
 * Статья достаётся правилами в духе «режима чтения»: меню, реклама, комментарии и кнопки
 * «поделиться» отбрасываются, остаётся блок с основным текстом; разметка — только безопасная
 * (абзацы, заголовки, списки, цитаты, код, таблицы, картинки, ссылки).
 * renderPage: сохранённая копия → узлы для показа (разрешённые теги и атрибуты ещё раз проверяются).
 */
import { esc } from '../../core/util.js';
import { renderMarkdown, toPlain } from '../chats/markdown.js';
import { TEXT_LIMIT } from './model.js';
import { mimeExt } from './store.js';

const MAX_IMAGES = 40;          // картинок одной статьи
const IMG_JOBS = 4;             // скачиваются одновременно

// ───────── ссылки ─────────
/** Ссылка из ввода пользователя: «habr.com/ru/…», «www.…» → https://…; не http(s) — ''. */
export function normalizeUrl(raw) {
  let s = String(raw || '').trim().replace(/^<|>$/g, '');
  if (!s) return '';
  if (/^www\./i.test(s)) s = 'https://' + s;
  else if (!/^[a-z][a-z\d+.-]*:/i.test(s) && /^[\p{L}\d-]+(\.[\p{L}\d-]+)+(:\d+)?(\/|$)/u.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    if (!/^https?:$/.test(u.protocol) || !u.hostname) return '';
    // метки рекламных кампаний ссылке не нужны
    for (const k of [...u.searchParams.keys()]) if (/^(utm_\w+|yclid|gclid|fbclid|_openstat|mc_cid|mc_eid)$/i.test(k)) u.searchParams.delete(k);
    return u.href;
  } catch (e) {
    return '';
  }
}

/** Ссылки в тексте (http, https, www.) без завершающих знаков препинания. */
export function findUrls(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/(?:https?:\/\/|www\.)[^\s<>"'«»]+/giu)) {
    let u = m[0];
    // «…/Rust_(язык)» — скобка часть ссылки, «(см. https://…)» — нет
    while (/[.,;:!?…»"')\]}]$/.test(u)) {
      const last = u[u.length - 1];
      if (last === ')' && (u.match(/\(/g) || []).length >= (u.match(/\)/g) || []).length) break;
      u = u.slice(0, -1);
    }
    const n = normalizeUrl(u);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

export function siteName(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
}

/** Имя файла из ссылки: «…/files/Отчёт%202026.pdf» → «Отчёт 2026». */
function fileTitle(url) {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
    return last.replace(/\.[a-z\d]{2,5}$/i, '').replace(/[_+]+/g, ' ').trim().slice(0, 100);
  } catch (e) {
    return '';
  }
}

// ───────── кодировка ─────────
/** Байты страницы → текст: кодировка из заголовка, из <meta charset> или по содержимому. */
export function decodeHtml(bytes, charset = '') {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let cs = String(charset || '').toLowerCase();
  if (u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) cs = 'utf-8';
  if (!cs) {
    const head = new TextDecoder('windows-1252').decode(u8.subarray(0, 4096));
    const m = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head);
    if (m) cs = m[1].toLowerCase();
  }
  const tryDecode = (label) => { try { return new TextDecoder(label).decode(u8); } catch (e) { return null; } };
  let text = cs ? tryDecode(cs) : null;
  if (text == null) {
    text = tryDecode('utf-8') || '';
    const bad = (text.match(/�/g) || []).length;
    if (bad > 20 && bad > text.length / 1000) text = tryDecode('windows-1251') || text;
  }
  return text;
}

// ───────── статья из HTML ─────────
const DROP = new Set(['script', 'style', 'template', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form',
  'button', 'input', 'select', 'textarea', 'option', 'svg', 'canvas', 'video', 'audio', 'source', 'track', 'map', 'area',
  'dialog', 'nav', 'aside', 'footer', 'link', 'meta', 'base', 'title', 'head', 'label', 'fieldset', 'legend', 'menu', 'math']);
const BLOCK = new Set(['p', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'blockquote', 'figure', 'figcaption',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'div']);
const INLINE = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup', 'code', 'kbd', 'samp',
  'var', 'q', 'abbr', 'cite', 'time', 'dfn']);
const RENAME = { h1: 'h2', strike: 's', tt: 'code', details: 'div', summary: 'p', section: 'div', article: 'div', main: 'div',
  center: 'div', header: 'div', hgroup: 'div', address: 'p' };
const TEXT_BLOCKS = new Set(['p', 'div', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'blockquote', 'figure',
  'figcaption', 'table', 'tr', 'caption', 'pre', 'hr']);

const UNLIKELY = /(^|[\s_-])(ad|ads|adv|advert|advertisement|banner|breadcrumbs?|combx|comments?|community|consent|cookies?|disqus|donate|footer|gdpr|header|hidden|legends|menu|modal|navbar|nav|newsletter|outbrain|pager|pagination|paywall|popup|promo|related|remark|replies|rss|share|sharing|shoutbox|sidebar|skyscraper|social|sponsored?|subscribe|subscription|supplemental|taboola|toolbar|tooltip|widget|recommend\w*|read-?more|also)([\s_-]|$)/i;
const MAYBE = /and|article|body|column|content|main|shadow|post|entry|text|story|prose|markdown/i;
const POSITIVE = /article|body|content|entry|hentry|h-entry|main|page|post|text|blog|story|prose|markdown/i;
const NEGATIVE = /hidden|^hid$|\shid\s|banner|combx|comment|com-|contact|foot|footnote|gdpr|masthead|media|meta|outbrain|promo|related|scroll|share|shoutbox|sidebar|skyscraper|sponsor|shopping|tags|tool|widget|subscribe|social|breadcrumb/i;

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

/** HTML страницы → { title, site, author, published, description, cover, lang, root, text, paragraphs }.
 *  root — элемент с очищенной статьёй (картинки с абсолютными адресами в src). */
export function extractArticle(html, pageUrl) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  let base = pageUrl;
  const baseEl = doc.querySelector('base[href]');
  if (baseEl) { try { base = new URL(baseEl.getAttribute('href'), pageUrl).href; } catch (e) { /* своя база */ } }
  const abs = (u, kind = 'img') => {
    const s = String(u || '').trim();
    if (!s) return '';
    if (kind === 'img' && /^data:image\//i.test(s)) return s.length > 600 ? s : '';
    if (kind === 'link' && /^mailto:/i.test(s)) return s;
    try {
      const x = new URL(s, base);
      return /^https?:$/.test(x.protocol) ? x.href : '';
    } catch (e) {
      return '';
    }
  };
  const meta = (...sels) => {
    for (const sel of sels) {
      const el = doc.querySelector(sel);
      const v = el && (el.getAttribute('content') || el.getAttribute('href') || '').trim();
      if (v) return v;
    }
    return '';
  };
  const ld = jsonLd(doc);
  const site = (meta('meta[property="og:site_name"]') || (ld && ld.publisher && ld.publisher.name) || siteName(pageUrl)).slice(0, 80);
  const h1 = doc.querySelector('h1');
  const title = cleanTitle(meta('meta[property="og:title"]', 'meta[name="twitter:title"]') || (ld && ld.headline) || doc.title || (h1 && h1.textContent), site);
  let author = meta('meta[name="author"]', 'meta[property="article:author"]', 'meta[name="twitter:creator"]') || authorOf(ld);
  if (/^https?:/i.test(author)) author = authorOf(ld);
  if (!author) {
    const a = doc.querySelector('[rel="author"], [itemprop="author"] [itemprop="name"], [itemprop="author"], .author-name, .byline__name');
    author = a ? a.textContent.replace(/\s+/g, ' ').trim() : '';
  }
  const published = meta('meta[property="article:published_time"]', 'meta[itemprop="datePublished"]', 'meta[name="date"]') ||
    (ld && ld.datePublished) || ((doc.querySelector('time[datetime]') || { getAttribute: () => '' }).getAttribute('datetime') || '');
  const description = meta('meta[property="og:description"]', 'meta[name="description"]', 'meta[name="twitter:description"]').replace(/\s+/g, ' ').slice(0, 600);
  const cover = abs(meta('meta[property="og:image"]', 'meta[property="og:image:url"]', 'meta[name="twitter:image"]', 'link[rel="image_src"]') || imageOfLd(ld));
  const lang = (doc.documentElement.getAttribute('lang') || '').slice(0, 12);

  prepare(doc);
  const found = pickContent(doc);
  const root = doc.createElement('div');
  if (found) clean(found, root, { doc, abs, seen: new Set() });
  tidy(root, title);
  let text = textOf(root);
  // некоторые сайты отдают текст только в описании для поисковиков
  if (text.length < 400 && ld && typeof ld.articleBody === 'string' && ld.articleBody.length > text.length + 200) {
    root.textContent = '';
    for (const para of ld.articleBody.split(/\n\s*\n|\r\n\r\n/)) {
      const t = para.trim();
      if (!t) continue;
      const p = doc.createElement('p');
      p.textContent = t;
      root.appendChild(p);
    }
    text = textOf(root);
  }
  return {
    title, site, author: author.slice(0, 120), published: String(published || '').slice(0, 40), description, cover, lang,
    root, text, paragraphs: root.querySelectorAll('p, li, pre, blockquote').length,
  };
}

/** «Как устроен async в Rust / Хабр» → «Как устроен async в Rust». */
function cleanTitle(raw, site) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  const parts = t.split(/\s+[|—–\-/·:]\s+/);
  if (parts.length > 1) {
    const last = norm(parts[parts.length - 1]);
    const s = norm(site);
    if (last && s && (s.includes(last) || last.includes(s.replace(/\.\w+$/, '')))) t = parts.slice(0, -1).join(' — ');
  }
  return t.slice(0, 200);
}

function jsonLd(doc) {
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    let data;
    try { data = JSON.parse(s.textContent); } catch (e) { continue; }
    const list = Array.isArray(data) ? data : data && Array.isArray(data['@graph']) ? data['@graph'] : [data];
    for (const x of list) {
      const type = [].concat((x && x['@type']) || []).join(' ');
      if (/Article|BlogPosting|NewsArticle|Report|Posting/.test(type) && (x.headline || x.articleBody)) return x;
    }
  }
  return null;
}
const authorOf = (ld) => {
  const a = ld && ld.author;
  const one = Array.isArray(a) ? a[0] : a;
  return String((one && (one.name || (typeof one === 'string' ? one : ''))) || '').trim();
};
const imageOfLd = (ld) => {
  const im = ld && ld.image;
  const one = Array.isArray(im) ? im[0] : im;
  return String((one && (one.url || (typeof one === 'string' ? one : ''))) || '');
};

/** Убрать служебные части сайта до поиска статьи. */
function prepare(doc) {
  for (const el of doc.querySelectorAll('script, style, template, iframe, form, nav, aside, footer, dialog, svg, canvas, [role="navigation"], [role="banner"], [role="complementary"], [role="contentinfo"], [role="dialog"], [role="alert"], [role="menu"]')) {
    if (el.closest('pre')) continue;
    el.remove();
  }
  // шапка страницы — с меню; шапка статьи (название, дата) остаётся
  for (const h of doc.querySelectorAll('header')) if (h.parentElement === doc.body || h.querySelector('nav, ul > li > a')) h.remove();
  for (const el of [...doc.body ? doc.body.querySelectorAll('*') : []]) {
    if (!el.isConnected || el.closest('pre, code')) continue;
    const tag = el.tagName;
    if (tag === 'ARTICLE' || tag === 'MAIN' || tag === 'A' || tag === 'BODY') continue;
    const cls = `${el.getAttribute('class') || ''} ${el.id || ''}`;
    if (cls.length > 1 && UNLIKELY.test(cls) && !MAYBE.test(cls)) { el.remove(); continue; }
    if (el.hidden || el.getAttribute('aria-hidden') === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.getAttribute('style') || '')) el.remove();
  }
}

const texts = new WeakMap();
function textLen(el) {
  let n = texts.get(el);
  if (n == null) { n = el.textContent.replace(/\s+/g, ' ').trim().length; texts.set(el, n); }
  return n;
}
function linkDensity(el) {
  const total = textLen(el);
  if (!total) return 0;
  let links = 0;
  for (const a of el.querySelectorAll('a')) links += a.textContent.replace(/\s+/g, ' ').trim().length;
  return Math.min(1, links / total);
}
function classWeight(el) {
  const cls = `${el.getAttribute('class') || ''} ${el.id || ''}`;
  let w = 0;
  if (POSITIVE.test(cls)) w += 25;
  if (NEGATIVE.test(cls)) w -= 25;
  return w;
}
function baseScore(el) {
  const s = { DIV: 5, ARTICLE: 10, MAIN: 6, SECTION: 3, PRE: 3, TD: 3, BLOCKQUOTE: 3, ADDRESS: -3, OL: -3, UL: -3, DL: -3, DD: -3, DT: -3, LI: -3, FORM: -3, TH: -5 }[el.tagName] || 0;
  return s + (/^H[1-6]$/.test(el.tagName) ? -5 : 0) + classWeight(el);
}

/** Блок с основным текстом страницы. */
function pickContent(doc) {
  const body = doc.body;
  if (!body) return null;
  const explicit = doc.querySelector('[itemprop="articleBody"]');
  if (explicit && textLen(explicit) > 400) return explicit;
  const arts = [...doc.querySelectorAll('article')].filter((a) => textLen(a) > 500 && linkDensity(a) < 0.5);
  if (arts.length === 1) return arts[0];

  const cand = new Map();
  for (const el of body.querySelectorAll('p, pre, td, blockquote, li, div, section')) {
    if ((el.tagName === 'DIV' || el.tagName === 'SECTION') && el.querySelector('p, div, section, pre, table, ul, ol, blockquote, article')) continue;
    const len = textLen(el);
    if (len < 25) continue;
    const t = el.textContent;
    const s = 1 + (t.match(/[,，]/g) || []).length + Math.min(3, Math.floor(len / 100));
    let p = el.parentElement;
    for (let level = 0; p && p !== doc.documentElement && level < 3; level++, p = p.parentElement) {
      if (!cand.has(p)) cand.set(p, baseScore(p));
      cand.set(p, cand.get(p) + s / (level === 0 ? 1 : level === 1 ? 2 : level * 3));
    }
  }
  let best = null, bestScore = 0;
  for (const [el, sc] of cand) {
    const f = sc * (1 - linkDensity(el));
    if (f > bestScore) { bestScore = f; best = el; }
  }
  if (!best) return arts[0] || doc.querySelector('main') || body;
  // лучший блок может быть частью статьи: поднимаемся, пока родитель оценён почти так же высоко
  for (let i = 0; i < 3; i++) {
    const p = best.parentElement;
    if (!p || p === body || p === doc.documentElement) break;
    const ps = (cand.get(p) || 0) * (1 - linkDensity(p));
    if (ps >= bestScore * 0.75) best = p; else break;
  }
  // соседние блоки с текстом — тоже статья (сайты, где текст разбит на несколько контейнеров)
  const parent = best.parentElement;
  if (!parent || parent === doc.documentElement) return best;
  const keep = [];
  for (const sib of parent.children) {
    if (sib === best) { keep.push(sib); continue; }
    const sc = (cand.get(sib) || 0) * (1 - linkDensity(sib));
    const para = sib.tagName === 'P' && textLen(sib) > 80 && linkDensity(sib) < 0.25;
    if (sc >= Math.max(10, bestScore * 0.2) || para) keep.push(sib);
  }
  if (keep.length === 1) return best;
  const wrap = doc.createElement('div');
  for (const el of keep) wrap.appendChild(el.cloneNode(true));
  return wrap;
}

/** Лучший адрес из srcset: самый широкий (или с наибольшей плотностью). */
function bestSrcset(s) {
  let best = '', bw = -1;
  for (const part of String(s || '').split(/,\s+(?=\S)/)) {
    const [u, d] = part.trim().split(/\s+/);
    if (!u) continue;
    const w = d ? parseFloat(d) * (/x$/i.test(d) ? 1000 : 1) : 1;
    if (w > bw) { bw = w; best = u; }
  }
  return best;
}

function pickSrc(img) {
  const list = ['data-src', 'data-lazy-src', 'data-original', 'data-actualsrc', 'data-hi-res-src', 'data-full-src', 'data-url'].map((a) => img.getAttribute(a));
  list.push(bestSrcset(img.getAttribute('data-srcset')), bestSrcset(img.getAttribute('srcset')), img.getAttribute('src'));
  for (const s of list) {
    const v = String(s || '').trim();
    if (!v) continue;
    if (/^data:/i.test(v) && v.length < 600) continue;               // прозрачная заглушка «ленивой» картинки
    if (/(^|\/)(blank|spacer|pixel|placeholder|transparent)\.(gif|png)/i.test(v)) continue;
    return v;
  }
  return '';
}

function imageOf(node, ctx) {
  const img = node.tagName === 'IMG' ? node : node.querySelector('img');
  let src = '';
  if (node.tagName === 'PICTURE') {
    for (const s of node.querySelectorAll('source')) { src = bestSrcset(s.getAttribute('srcset') || s.getAttribute('data-srcset')); if (src) break; }
  }
  if (img) src = src || pickSrc(img);
  src = ctx.abs(src);
  if (!src || !img) return null;
  const w = parseInt(img.getAttribute('width'), 10), h = parseInt(img.getAttribute('height'), 10);
  if ((w && w <= 3) || (h && h <= 3) || /\/(pixel|beacon|tracking|counter)\b|[?&](pixel|beacon)=/i.test(src)) return null;
  const alt = String(img.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  // эмодзи-картинки — просто символом
  if (/emoji|emoticon|smiley/i.test(img.getAttribute('class') || '') || (alt && alt.length <= 4 && /\p{Extended_Pictographic}/u.test(alt))) return ctx.doc.createTextNode(alt);
  if (ctx.seen.has(src)) return null;
  ctx.seen.add(src);
  const out = ctx.doc.createElement('img');
  out.setAttribute('src', src);
  if (alt) out.setAttribute('alt', alt);
  return out;
}

function codeLang(pre) {
  const cls = `${pre.getAttribute('class') || ''} ${(pre.querySelector('code') || pre).getAttribute('class') || ''} ${pre.getAttribute('data-lang') || ''} ${pre.getAttribute('lang') || ''}`;
  const m = /(?:language-|lang-|brush:\s*|highlight-source-)?\b(js|javascript|ts|typescript|python|py|rust|rs|go|java|kotlin|c\+\+|cpp|csharp|cs|c|php|ruby|rb|swift|sql|bash|sh|shell|powershell|ps1|json|yaml|yml|xml|html|css|scss|markdown|md)\b/i.exec(cls);
  return m ? m[1].toLowerCase() : '';
}

function clean(src, out, ctx) {
  const { doc } = ctx;
  for (const node of [...src.childNodes]) {
    if (node.nodeType === 3) { out.appendChild(doc.createTextNode(node.data)); continue; }
    if (node.nodeType !== 1) continue;
    const tag = node.tagName.toLowerCase();
    if (DROP.has(tag)) continue;
    if (tag === 'img' || tag === 'picture') { const im = imageOf(node, ctx); if (im) out.appendChild(im); continue; }
    if (tag === 'br' || tag === 'hr') { out.appendChild(doc.createElement(tag)); continue; }
    if (tag === 'pre') {
      const pre = doc.createElement('pre');
      const lang = codeLang(node);
      if (lang) pre.setAttribute('data-lang', lang);
      pre.textContent = node.textContent.replace(/^\n+|\s+$/g, '');
      if (pre.textContent) out.appendChild(pre);
      continue;
    }
    if (tag === 'a') {
      const href = ctx.abs(node.getAttribute('href'), 'link');
      if (!href) { clean(node, out, ctx); continue; }
      const a = doc.createElement('a');
      a.setAttribute('href', href);
      clean(node, a, ctx);
      if (a.textContent.trim() || a.querySelector('img')) out.appendChild(a);
      continue;
    }
    const name = RENAME[tag] || tag;
    if (BLOCK.has(name) || INLINE.has(name)) {
      const el = doc.createElement(name);
      if (name === 'td' || name === 'th') {
        for (const at of ['colspan', 'rowspan']) {
          const v = parseInt(node.getAttribute(at), 10);
          if (v > 1 && v <= 20) el.setAttribute(at, String(v));
        }
      }
      if (name === 'ol') {
        const v = parseInt(node.getAttribute('start'), 10);
        if (v > 1 && v < 10000) el.setAttribute('start', String(v));
      }
      clean(node, el, ctx);
      out.appendChild(el);
      continue;
    }
    clean(node, out, ctx);        // span, font, неизвестные и свои элементы сайта — только содержимое
  }
}

/** Текст до элемента внутри root (есть ли перед ним содержимое). */
function textBefore(root, el) {
  let s = '';
  for (let n = el; n && n !== root; n = n.parentNode) {
    for (let p = n.previousSibling; p; p = p.previousSibling) s += p.textContent || '';
  }
  return s.trim();
}

/** Доубрать: списки ссылок, пустые блоки, повтор названия и строку «автор · дата» в начале.
 *  root не вставлен в документ — поэтому «ещё внутри» проверяется через root.contains. */
function tidy(root, title) {
  for (const el of [...root.querySelectorAll('ul, ol, div, p, table, dl')]) {
    if (!root.contains(el)) continue;
    texts.delete(el);
    const len = textLen(el);
    if (len && len < 700 && linkDensity(el) > 0.55 && !el.querySelector('img, pre')) el.remove();
  }
  let again = true;
  while (again) {
    again = false;
    for (const el of [...root.querySelectorAll('*')]) {
      if (!root.contains(el) || /^(IMG|BR|HR|TD|TH)$/.test(el.tagName)) continue;
      if (!el.textContent.trim() && !el.querySelector('img, hr')) { el.remove(); again = true; }
    }
  }
  // заголовок статьи показывается отдельно — его повтор в начале копии не нужен
  const first = root.querySelector('h2, h3');
  const t = norm(title);
  if (first && t && !textBefore(root, first)) {
    const h = norm(first.textContent);
    if (h === t || (t.length >= 12 && (h.startsWith(t) || t.startsWith(h)))) first.remove();
  }
  // короткая строка с датой (автор, время публикации) до первого абзаца
  for (const el of [...root.querySelectorAll('time')]) {
    const box = el.closest('div, p') || el;
    if (root.contains(box) && textLen(box) < 140 && !box.querySelector('img, pre') && !textBefore(root, box).length) box.remove();
  }
  for (const br of [...root.querySelectorAll('br + br + br')]) br.remove();
}

/** Простой текст статьи: абзацы через пустую строку, пункты списков с «•». */
export function textOf(root) {
  let out = '';
  const walk = (n) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) { out += c.data.replace(/\s+/g, ' '); continue; }
      if (c.nodeType !== 1) continue;
      const t = c.tagName.toLowerCase();
      if (t === 'br') { out += '\n'; continue; }
      if (t === 'img') continue;
      if (t === 'pre') { out += `\n\n${c.textContent}\n\n`; continue; }
      const block = TEXT_BLOCKS.has(t);
      if (block) out += '\n\n';
      if (t === 'li') out += '• ';
      walk(c);
      if (block) out += '\n\n';
      else if (t === 'td' || t === 'th') out += '  ';
    }
  };
  walk(root);
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
}

// ───────── сохранение ─────────
async function pool(list, n, fn) {
  let i = 0;
  const worker = async () => { while (i < list.length) { const k = i++; await fn(list[k], k); } };
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, worker));
}

/** data:image/…;base64,… → { bytes, ext }. */
function fromDataUri(uri) {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/is.exec(uri);
  if (!m) throw new Error('неверная картинка');
  const ext = mimeExt(m[1]);
  if (!ext) throw new Error('неизвестный формат картинки');
  let bytes;
  if (m[2]) {
    const bin = atob(m[3].replace(/\s+/g, ''));
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(m[3]));
  }
  return { bytes, ext };
}

/** Картинка не скачалась — убираем её, а подпись без картинки — вместе с рисунком. */
function dropImage(img) {
  const fig = img.closest('figure');
  img.remove();
  if (fig && !fig.querySelector('img')) fig.remove();
}

/**
 * Сохранить страницу по ссылке. onStage('page' | 'images', { done, total }) — ход загрузки.
 * → { kind: 'article' | 'link' | 'image' | 'file', url, site, title, author, published, description,
 *     lang, text, html?, cover?, media?, mime?, files, offline? }
 */
export async function savePage(store, rawUrl, { onStage = () => {} } = {}) {
  const url = normalizeUrl(rawUrl);
  if (!url) throw new Error('это не ссылка на страницу в интернете');
  onStage('page');
  const r = await store.fetchPage(url);
  const finalUrl = r.url || url;
  const site = siteName(finalUrl);
  if (r.media) {
    return { kind: /^image\//.test(r.mime) ? 'image' : 'file', url: finalUrl, site, title: fileTitle(finalUrl), media: r.media, mime: r.mime, files: [r.media] };
  }
  const source = decodeHtml(r.bytes, r.charset);
  if (r.mime && !/html|xml/.test(r.mime)) {
    // Markdown (README, документация) — оформленным текстом; простой текст и JSON — как есть
    const raw = source.slice(0, TEXT_LIMIT);
    const md = /markdown/.test(r.mime) || /\.(md|markdown)(?:$|[?#])/i.test(finalUrl);
    const head = md ? (/^#\s+(.+?)\s*#*\s*$/m.exec(raw) || [])[1] || '' : '';
    let html = md ? renderMarkdown(raw) : `<pre>${esc(raw)}</pre>`;
    // первый заголовок становится названием — в копии он не повторяется
    if (head) html = html.replace(/^\s*<h1>[\s\S]*?<\/h1>/, '');
    return {
      kind: 'article', url: finalUrl, site, title: (head || fileTitle(finalUrl) || site).slice(0, 200),
      text: md ? toPlain(raw) : raw, html, files: [], offline: { at: Date.now(), images: 0, failed: 0 },
    };
  }
  const a = extractArticle(source, finalUrl);
  const out = { url: finalUrl, site: a.site || site, title: a.title || site, author: a.author, published: a.published, description: a.description, lang: a.lang, files: [], cover: '' };
  const names = new Map();        // адрес картинки → имя в media
  const grab = async (src) => {
    if (names.has(src)) return names.get(src);
    let name;
    if (/^data:/i.test(src)) { const d = fromDataUri(src); name = await store.putMedia(d.bytes, d.ext); }
    else name = (await store.fetchMedia(src, finalUrl)).name;
    names.set(src, name);
    out.files.push(name);
    return name;
  };
  const isArticle = a.text.length >= 500 || (a.text.length >= 200 && a.paragraphs >= 3);
  onStage('images', { done: 0, total: 0 });
  if (a.cover) { try { out.cover = await grab(a.cover); } catch (e) { /* без обложки */ } }
  if (!isArticle) return { ...out, kind: 'link', text: a.text.slice(0, 4000) };

  const imgs = [...a.root.querySelectorAll('img[src]')];
  const take = imgs.slice(0, MAX_IMAGES);
  let saved = 0, failed = 0, done = 0;
  onStage('images', { done: 0, total: take.length });
  await pool(take, IMG_JOBS, async (img) => {
    const src = img.getAttribute('src');
    try {
      const name = await grab(src);
      img.removeAttribute('src');
      img.setAttribute('data-media', name);
      saved++;
    } catch (e) {
      failed++;
      dropImage(img);
    }
    onStage('images', { done: ++done, total: take.length });
  });
  for (const img of imgs.slice(MAX_IMAGES)) { dropImage(img); failed++; }
  if (!out.cover && a.root.querySelector('img[data-media]')) out.cover = a.root.querySelector('img[data-media]').getAttribute('data-media');
  return { ...out, kind: 'article', text: a.text.slice(0, TEXT_LIMIT), html: a.root.innerHTML, offline: { at: Date.now(), images: saved, failed } };
}

// ───────── показ офлайн-копии ─────────
const VIEW = new Set([...BLOCK, ...INLINE, 'a', 'img', 'pre', 'br', 'hr']);
const SKIP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'svg', 'math', 'form', 'link', 'meta', 'base', 'button']);

/** Сохранённая копия → DocumentFragment: только разрешённые теги; картинки — из media архива,
 *  ссылки помечены data-link (открываются в браузере), таблицы — в прокручиваемой обёртке. */
export function renderPage(html, store) {
  const src = new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html').body;
  const frag = document.createDocumentFragment();
  const copy = (from, to) => {
    for (const n of from.childNodes) {
      if (n.nodeType === 3) { to.appendChild(document.createTextNode(n.data)); continue; }
      if (n.nodeType !== 1) continue;
      const tag = n.tagName.toLowerCase() === 'h1' ? 'h2' : n.tagName.toLowerCase();
      if (SKIP.has(tag)) continue;
      if (!VIEW.has(tag)) { copy(n, to); continue; }
      if (tag === 'img') {
        const name = n.getAttribute('data-media') || '';
        if (!/^[\w-]{1,64}\.[a-z\d]{2,5}$/.test(name)) continue;
        const img = document.createElement('img');
        img.setAttribute('data-media', name);
        img.alt = n.getAttribute('alt') || '';
        img.loading = 'lazy';
        img.decoding = 'async';
        const u = store.mediaUrl(name);
        if (u) img.src = u;
        to.appendChild(img);
        continue;
      }
      const el = document.createElement(tag);
      if (tag === 'a') {
        const href = n.getAttribute('href') || '';
        if (/^(https?:|mailto:)/i.test(href)) { el.setAttribute('href', href); el.setAttribute('data-link', ''); el.title = href; }
      } else if (tag === 'pre') {
        const lang = n.getAttribute('data-lang');
        if (lang && /^[\w+#-]{1,20}$/.test(lang)) el.setAttribute('data-lang', lang);
      } else if (tag === 'td' || tag === 'th') {
        for (const at of ['colspan', 'rowspan']) { const v = parseInt(n.getAttribute(at), 10); if (v > 1 && v <= 20) el.setAttribute(at, String(v)); }
      } else if (tag === 'ol') {
        const v = parseInt(n.getAttribute('start'), 10);
        if (v > 1) el.setAttribute('start', String(v));
      }
      copy(n, el);
      if (tag === 'table') {
        const wrap = document.createElement('div');
        wrap.className = 'ar-table';
        wrap.appendChild(el);
        to.appendChild(wrap);
      } else {
        to.appendChild(el);
      }
    }
  };
  copy(src, frag);
  return frag;
}
