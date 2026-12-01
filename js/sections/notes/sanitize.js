/* OmniArchive · Заметки — очистка разметки текста блоков.
 *
 * В блоках хранится только строчная разметка: <b> <i> <u> <s> <code> <mark> <a href> <br>.
 * Остальное (стили, скрипты, картинки, обёртки) убирается, текст остаётся. Через эту очистку
 * проходит всё, что попадает в редактор: набранное, вставленное из буфера и правки участников
 * командного пространства.
 */

const TAGS = {
  B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', INS: 'u', S: 's', STRIKE: 's', DEL: 's',
  CODE: 'code', KBD: 'code', SAMP: 'code', TT: 'code', MARK: 'mark', A: 'a', BR: 'br',
};
const DROP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'HEAD', 'TITLE', 'META', 'LINK', 'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA']);
const BLOCKISH = new Set(['P', 'DIV', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'TABLE', 'UL', 'OL', 'DL', 'DT', 'DD', 'FIGURE', 'FIGCAPTION']);
const MERGEABLE = new Set(['b', 'i', 'u', 's', 'code', 'mark']);

/** Ссылка, которую можно оставить: http(s), mailto и якоря. */
export function safeHref(href) {
  const h = String(href || '').trim();
  if (/^(https?:|mailto:)/i.test(h)) return h.slice(0, 2048);
  if (/^www\./i.test(h)) return 'https://' + h.slice(0, 2040);
  return '';
}

// <template> разбирает HTML без загрузки картинок и запуска скриптов; создаётся при первой
// разметке — текст без тегов (и тесты в Node) обходится без DOM
let tplEl = null;
const template = () => tplEl || (tplEl = document.createElement('template'));

/** Чистая строчная разметка блока. pre — текст набран в редакторе (переводы строк сохраняются). */
export function cleanInline(input, { pre = true } = {}) {
  const src = String(input == null ? '' : input);
  if (!/[<&]/.test(src)) return pre ? escText(src) : escText(src.replace(/\s*\n\s*/g, ' '));
  const tpl = template();
  tpl.innerHTML = src;
  const out = document.createElement('div');
  walk(tpl.content, out, pre, []);
  tidy(out);
  let html = out.innerHTML;
  if (html === '<br>') html = '';
  return html;
}

function escText(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
}

/** Оформление из style="…" (так копируют Google Документы и Word). */
function styleTags(el) {
  const st = el.style;
  if (!st) return [];
  const out = [];
  const w = st.fontWeight;
  if (w === 'bold' || w === 'bolder' || Number(w) >= 600) out.push('b');
  if (st.fontStyle === 'italic') out.push('i');
  const deco = `${st.textDecorationLine || ''} ${st.textDecoration || ''}`;
  if (/underline/.test(deco)) out.push('u');
  if (/line-through/.test(deco)) out.push('s');
  return out;
}

function walk(src, dst, pre, open) {
  for (const n of [...src.childNodes]) {
    if (n.nodeType === 3) {
      const t = pre ? n.data : n.data.replace(/[\r\n\t]+/g, ' ');
      if (t) dst.appendChild(document.createTextNode(t));
      continue;
    }
    if (n.nodeType !== 1) continue;
    const tag = n.tagName.toUpperCase();
    if (DROP.has(tag)) continue;
    // блочные обёртки во вставленном тексте превращаются в переносы строк
    if (BLOCKISH.has(tag) && !pre) {
      if (dst.lastChild && !(dst.lastChild.nodeName === 'BR')) dst.appendChild(document.createElement('br'));
      walk(n, dst, pre, open);
      continue;
    }
    const keep = TAGS[tag];
    if (keep === 'br') { dst.appendChild(document.createElement('br')); continue; }
    if (keep === 'a') {
      const href = safeHref(n.getAttribute('href'));
      if (!href || open.includes('a')) { walk(n, dst, pre, open); continue; }
      const a = document.createElement('a');
      a.setAttribute('href', href);
      dst.appendChild(a);
      walk(n, a, pre, [...open, 'a']);
      continue;
    }
    // теги из стилей (Google Документы: <span style="font-weight:700">)
    const wanted = (keep ? [keep] : []).concat(n.style ? styleTags(n) : []).filter((t, i, a) => !open.includes(t) && a.indexOf(t) === i);
    if (!wanted.length) { walk(n, dst, pre, open); continue; }
    let host = dst;
    for (const t of wanted) { const e = document.createElement(t); host.appendChild(e); host = e; }
    walk(n, host, pre, [...open, ...wanted]);
  }
}

/** Пустые теги — убрать, соседние одинаковые — склеить. */
function tidy(el) {
  for (const c of [...el.childNodes]) if (c.nodeType === 1 && c.tagName !== 'BR') tidy(c);
  for (const c of [...el.childNodes]) {
    if (c.nodeType === 1 && c.tagName !== 'BR' && !c.firstChild) c.remove();
  }
  let c = el.firstChild;
  while (c) {
    const next = c.nextSibling;
    if (next && c.nodeType === 1 && next.nodeType === 1 && c.tagName === next.tagName &&
        MERGEABLE.has(c.tagName.toLowerCase())) {
      while (next.firstChild) c.appendChild(next.firstChild);
      next.remove();
      continue;
    }
    if (next && c.nodeType === 3 && next.nodeType === 3) {
      c.data += next.data;
      next.remove();
      continue;
    }
    c = next;
  }
}

// сущности, которые даёт сериализация разметки блоков (innerHTML)
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

/** Текст без разметки (<br> → перевод строки). */
export function htmlToText(html) {
  const s = String(html || '');
  if (!/[<&]/.test(s)) return s;
  // без тегов и с одними привычными сущностями — без разбора (так быстрее и работает вне браузера)
  if (!s.includes('<') && !/&(?!(?:amp|lt|gt|quot|#39|nbsp);)/.test(s)) return s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITIES[e]);
  const tpl = template();
  tpl.innerHTML = s.replace(/<br\s*\/?>/gi, '\n');
  return tpl.content.textContent || '';
}

/** Текст блока кода: экранированный, переводы строк — как есть. */
export const codeHtml = (text) => escText(String(text || '').replace(/\r\n?/g, '\n'));

/** Разметка из простого текста. */
export function textToHtml(text) {
  return escText(String(text || '')).replace(/\r?\n/g, '<br>');
}
