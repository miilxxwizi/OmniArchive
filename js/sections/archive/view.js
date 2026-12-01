/* OmniArchive · Архив — правая панель (рабочая область): полное содержимое элемента и обзор группы.
 *
 * Статья — офлайн-копия в режиме чтения, ссылка — карточка с обложкой, код — с номерами строк,
 * промпт — с выделенными {подстановками}, цитата, текст (Markdown), картинка, PDF, видео и звук.
 * Обзор группы — состав, популярные теги и карточки элементов. Действия — кнопки с data-a
 * (их обрабатывает ui.js).
 */
import { esc, plural } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { renderMarkdown } from '../chats/markdown.js';
import { renderPage } from './web.js';
import {
  KINDS, kindIcon, kindLabel, displayTitle, langName, ago, pubDate, itemsWord, countOf, kindCounts, topTags,
} from './model.js';

const btn = (a, ic, label, extra = '') => `<button type="button" class="btn btn-ghost btn-sm" data-a="${a}"${extra}>${icon(ic)}${esc(label)}</button>`;
const ibtn = (a, ic, tip, extra = '') => `<button type="button" class="icon-btn" data-a="${a}" data-tip="${esc(tip)}" aria-label="${esc(tip)}"${extra}>${icon(ic)}</button>`;

/** Подсветка найденных слов в уже экранированном тексте. */
export function mark(htmlText, words) {
  if (!words || !words.length) return htmlText;
  const parts = words.map((w) => w.stem || w.w).filter((w) => w && w.length >= 2)
    .map((w) => esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!parts.length) return htmlText;
  const re = new RegExp(`(${parts.join('|')})`, 'giu');
  // только в тексте, не внутри тегов
  return htmlText.replace(/(^|>)([^<]*)/g, (m, a, t) => a + t.replace(re, '<mark>$1</mark>'));
}

// ───────── элемент ─────────
function metaLine(it) {
  const parts = [`<span class="ar-kind">${icon(kindIcon(it))}${esc(kindLabel(it))}</span>`];
  if (it.site) parts.push(`<span>${esc(it.site)}</span>`);
  if (it.author && it.kind !== 'quote') parts.push(`<span>${esc(it.author)}</span>`);
  const pub = pubDate(it.published);
  if (pub) parts.push(`<span>${esc(pub)}</span>`);
  if (it.kind === 'prompt' && it.model) parts.push(`<span>для ${esc(it.model)}</span>`);
  parts.push(`<span title="${esc(new Date(it.created).toLocaleString('ru-RU'))}">добавлено ${esc(ago(it.created))}</span>`);
  if (it.kind === 'article' && it.offline && !it.offline.error) {
    const n = it.offline.images || 0;
    parts.push(`<span class="ar-offline" data-tip="Страница сохранена на этом компьютере и читается без интернета">${icon('check')}офлайн-копия${n ? ` · ${n} ${plural(n, 'картинка', 'картинки', 'картинок')}` : ''}</span>`);
  }
  return `<div class="ar-meta">${parts.join('')}</div>`;
}

function tagsLine(it) {
  const tags = (it.tags || []).map((t) =>
    `<span class="ar-tag"><button type="button" class="ar-tag-t" data-a="tag" data-tag="${esc(t)}" data-tip="Найти всё с этим тегом">#${esc(t)}</button>` +
    `<button type="button" class="ar-tag-x" data-a="tag-remove" data-tag="${esc(t)}" aria-label="Убрать тег ${esc(t)}">${icon('x')}</button></span>`).join('');
  return `<div class="ar-tags">${tags}<button type="button" class="ar-tag-add" data-a="tag-add">${icon('plus')}тег</button></div>`;
}

function summaryBox(it, { busy, aiReady }) {
  const by = it.summaryBy === 'ai' ? 'ИИ' : it.summaryBy === 'user' ? 'вручную' : it.summaryBy === 'auto' ? 'по тексту' : '';
  if (busy === 'describing' && !it.summary) {
    return `<div class="ar-sum busy"><div class="ar-sum-head"><span class="ar-sum-t">${icon('spark')}Кратко</span></div>` +
      '<p class="ar-sum-wait"><span class="spinner"></span>Модель пишет выжимку и теги…</p></div>';
  }
  if (!it.summary) {
    // описывать нечего: картинка без подписи, файл без текста (модель видит только текст)
    if (!String(it.text || '').trim() && !String(it.description || '').trim()) return '';
    if (!['article', 'link', 'note', 'code', 'file'].includes(it.kind) && !aiReady) return '';
    return `<div class="ar-sum empty"><div class="ar-sum-head"><span class="ar-sum-t">${icon('spark')}Кратко</span>` +
      `<span class="ar-sum-acts">${aiReady ? ibtn('describe', 'refresh', 'Выжимка и теги от модели') : ''}${ibtn('summary-edit', 'pencil', 'Написать самому')}</span></div>` +
      `<p class="ar-sum-none">${aiReady ? 'Выжимки пока нет — модель напишет её по кнопке справа.' : 'Выжимки нет. С локальной моделью её можно получить одной кнопкой.'}</p></div>`;
  }
  return `<div class="ar-sum"><div class="ar-sum-head"><span class="ar-sum-t">${icon('spark')}Кратко${by ? `<i>${by}</i>` : ''}</span>` +
    `<span class="ar-sum-acts">${aiReady ? ibtn('describe', 'refresh', 'Написать заново моделью') : ''}${ibtn('summary-edit', 'pencil', 'Изменить выжимку')}</span></div>` +
    `<p class="ar-sum-text">${esc(it.summary)}</p></div>`;
}

const codeHtml = (code) => esc(code).split('\n').map((l) => `<span class="ln">${l || ' '}</span>`).join('\n');

const promptHtml = (text) => esc(text).replace(/(\{[^{}\n]{1,40}\}|\[[^[\]\n]{1,40}\]|&lt;[^\n]{1,40}?&gt;)/g, '<span class="ar-ph">$1</span>');

function bodyHtml(it, { busy }) {
  switch (it.kind) {
    case 'article':
      return '<article class="ar-reader" data-page><div class="ar-loading"><span class="spinner"></span>Открываем офлайн-копию…</div></article>';
    case 'link': {
      const err = it.offline && it.offline.error;
      return `<div class="ar-link">${it.cover ? `<div class="ar-link-cover"><img data-media="${esc(it.cover)}" alt=""></div>` : ''}` +
        `<div class="ar-link-body"><div class="ar-link-site">${icon('globe')}${esc(it.site || '')}</div>` +
        `<div class="ar-link-title">${esc(displayTitle(it))}</div>` +
        `${it.description ? `<p class="ar-link-desc">${esc(it.description)}</p>` : ''}` +
        `<a class="ar-link-url" href="${esc(it.url)}" data-link>${esc(it.url)}</a>` +
        `<div class="ar-link-acts">${btn('open-url', 'external', 'Открыть в браузере')}` +
        `${busy === 'fetching' ? '<span class="ar-link-wait"><span class="spinner"></span>Сохраняем копию…</span>' : btn('refetch', 'download', 'Сохранить офлайн-копию')}</div>` +
        `${err ? `<p class="ar-link-err">${icon('info')}Офлайн-копию сохранить не удалось: ${esc(err)}</p>` : ''}` +
        `${!err && !it.offline ? '<p class="ar-link-note">Сохранена только ссылка — копия страницы не делалась.</p>' : ''}` +
        `${it.offline && it.offline.short ? '<p class="ar-link-note">На странице не нашлось статьи — сохранены название, описание и обложка.</p>' : ''}</div></div>`;
    }
    case 'code': {
      const lines = String(it.text || '').split('\n').length;
      return `<div class="ar-code"><div class="ar-code-head"><span>${esc(langName(it.lang || 'text'))} · ${lines} ${plural(lines, 'строка', 'строки', 'строк')}</span>` +
        `<button type="button" class="ar-code-btn" data-a="copy">${icon('copy')}Копировать</button></div>` +
        `<pre><code>${codeHtml(it.text || '')}</code></pre></div>`;
    }
    case 'prompt':
      return `<div class="ar-prompt"><div class="ar-prompt-text">${promptHtml(it.text || '')}</div>` +
        `<div class="ar-prompt-acts">${btn('copy', 'copy', 'Копировать')}${btn('to-composer', 'send', 'В ИИ-панель')}</div></div>`;
    case 'quote':
      return `<figure class="ar-quote"><blockquote>${esc(it.text || '')}</blockquote>` +
        `${it.author || it.origin ? `<figcaption>— ${esc(it.author || '')}${it.author && it.origin ? ', ' : ''}${it.origin ? `<cite>${esc(it.origin)}</cite>` : ''}</figcaption>` : ''}` +
        `${it.url ? `<a class="ar-quote-src" href="${esc(it.url)}" data-link>${icon('link')}${esc(it.site || it.url)}</a>` : ''}</figure>`;
    case 'note':
      return `<div class="ar-note md">${renderMarkdown(it.text || '')}</div>`;
    case 'image':
      return `<figure class="ar-image">${it.media ? `<button type="button" class="ar-image-btn" data-a="zoom" aria-label="Открыть крупно"><img data-media="${esc(it.media)}" alt="${esc(displayTitle(it))}"></button>` : ''}` +
        `${it.text ? `<figcaption>${esc(it.text)}</figcaption>` : ''}` +
        `${it.url ? `<a class="ar-quote-src" href="${esc(it.url)}" data-link>${icon('link')}${esc(it.site || it.url)}</a>` : ''}</figure>`;
    case 'file': {
      let media = '';
      if (/pdf/.test(it.mime)) media = `<iframe class="ar-pdf" data-media="${esc(it.media)}" title="${esc(displayTitle(it))}"></iframe>`;
      else if (/^video\//.test(it.mime)) media = `<video class="ar-video" data-media="${esc(it.media)}" controls preload="metadata"></video>`;
      else if (/^audio\//.test(it.mime)) media = `<audio class="ar-audio" data-media="${esc(it.media)}" controls preload="metadata"></audio>`;
      return `<div class="ar-file">${media}${it.url ? `<a class="ar-quote-src" href="${esc(it.url)}" data-link>${icon('link')}${esc(it.site || it.url)}</a>` : ''}` +
        `${it.text ? `<div class="ar-file-text"><div class="ar-file-cap">Текст из файла</div><p>${esc(it.text.slice(0, 20000))}</p></div>` : ''}</div>`;
    }
    default:
      return `<p class="ar-plain">${esc(it.text || '')}</p>`;
  }
}

/** Разметка элемента для правой панели. busy — что с ним сейчас делается. */
export function itemHtml(it, { busy = '', aiReady = false, words = [] } = {}) {
  const busyNote = busy === 'fetching' ? 'Сохраняем офлайн-копию страницы…' : busy === 'describing' ? 'Модель пишет выжимку и теги…' : busy === 'saving' ? 'Сохраняем…' : '';
  return `<header class="vh"><span class="vh-dot"></span><span class="vh-title">${mark(esc(displayTitle(it)), words)}</span><span class="vh-line"></span>` +
    `<span class="vh-acts">${it.url ? ibtn('open-url', 'external', 'Открыть оригинал в браузере') : ''}` +
    `${['code', 'prompt', 'quote', 'note'].includes(it.kind) ? ibtn('copy', 'copy', 'Копировать') : ''}` +
    `${ibtn('edit', 'pencil', 'Изменить')}${ibtn('item-menu', 'more', 'Ещё', ' aria-haspopup="menu"')}</span></header>` +
    '<div class="vbody"><div class="vscroll-area">' +
    `${busyNote ? `<div class="ar-busy"><span class="spinner"></span>${busyNote}</div>` : ''}` +
    `${metaLine(it)}${tagsLine(it)}${summaryBox(it, { busy, aiReady })}${bodyHtml(it, { busy })}` +
    `</div><div class="vtrack"><div class="vthumb"></div></div></div>`;
}

/** После вставки разметки: адреса медиа, офлайн-копия статьи. */
export function hydrateItem(panel, it, { store }) {
  for (const el of panel.querySelectorAll('[data-media]')) {
    const u = store.mediaUrl(el.dataset.media);
    if (u) el.src = u;
  }
  const page = panel.querySelector('[data-page]');
  if (!page) return Promise.resolve();
  const fallback = () => {
    page.innerHTML = it.text
      ? it.text.split(/\n\s*\n/).map((p) => `<p>${esc(p.trim())}</p>`).join('')
      : '<p class="ar-plain">Текст статьи не сохранился.</p>';
  };
  if (!it.page) { fallback(); return Promise.resolve(); }
  return store.getPage(it.id).then((html) => {
    if (!page.isConnected) return;
    page.textContent = '';
    page.appendChild(renderPage(html, store));
    if (!page.textContent.trim() && !page.querySelector('img')) fallback();
  }).catch(() => { if (page.isConnected) fallback(); });
}

// ───────── обзор группы ─────────
/** Обложка карточки: картинка, начало текста (код — моноширинным) или значок вида. */
function coverHtml(it) {
  if (it.cover || (it.kind === 'image' && it.media)) return `<img data-media="${esc(it.cover || it.media)}" alt="" loading="lazy">`;
  const text = String(it.text || '').trim();
  if (text && ['note', 'prompt', 'quote', 'code'].includes(it.kind)) {
    const snip = it.kind === 'code' ? text.split('\n').slice(0, 7).join('\n') : text.slice(0, 260).replace(/\s+/g, ' ');
    return `<span class="ar-card-snip${it.kind === 'code' ? ' mono' : ''}${it.kind === 'quote' ? ' quote' : ''}">${esc(snip)}</span>`;
  }
  return icon(kindIcon(it));
}

const cardHtml = (it, words) =>
  `<button type="button" class="ar-card" data-id="${esc(it.id)}">` +
  `<span class="ar-card-cover">${coverHtml(it)}</span>` +
  `<span class="ar-card-body"><span class="ar-card-kind">${esc(kindLabel(it))}${it.site ? ` · ${esc(it.site)}` : ''}</span>` +
  `<span class="ar-card-title">${mark(esc(displayTitle(it)), words)}</span>` +
  `<span class="ar-card-date">${esc(ago(it.created))}${it._busy ? ' · <span class="spinner"></span>' : ''}</span></span></button>`;

const QUICK = [['link', 'link', 'Ссылка'], ['code', 'code', 'Код'], ['prompt', 'wand', 'Промпт'], ['quote', 'quote', 'Цитата'], ['note', 'text', 'Текст'], ['file', 'image', 'Картинка или файл']];

/** Обзор группы: состав, теги, карточки (shown — элементы после поиска). */
export function overviewHtml(group, all, shown, { words = [], searching = false } = {}) {
  if (!group) {
    return '<header class="vh"><span class="vh-dot"></span><span class="vh-title">Архив</span><span class="vh-line"></span></header>' +
      '<div class="vbody"><div class="vscroll-area"><div class="ar-empty"><div class="ar-empty-icon">' + icon('archive') + '</div>' +
      '<h3>Создайте первую группу</h3><p>Группы — это папки на ленте сверху: «Статьи», «Код», «Промпты»… В них складываются ссылки, статьи, фрагменты кода, промпты, скриншоты и цитаты.</p>' +
      `<div class="ar-empty-acts">${btn('group-new', 'plus', 'Новая группа')}</div></div></div><div class="vtrack"><div class="vthumb"></div></div></div>`;
  }
  const head = `<header class="vh"><span class="vh-dot"></span><span class="vh-title">${esc(group.name)}</span><span class="vh-line"></span>` +
    `<span class="vh-acts">${ibtn('add', 'plus', 'Добавить в группу')}${ibtn('group-menu', 'more', 'Действия с группой', ' aria-haspopup="menu"')}</span></header>`;
  if (!all.length) {
    return head + '<div class="vbody"><div class="vscroll-area"><div class="ar-empty"><div class="ar-empty-icon">' + icon('archive') + '</div>' +
      `<h3>В группе «${esc(group.name)}» пока пусто</h3>` +
      '<p>Добавьте сюда ссылку, код, текст или картинку. Можно и через ИИ-панель внизу: вставьте ссылку и напишите <b>«Закинь это в архив в категорию ' + esc(group.name) + '»</b>. Файлы и ссылки можно просто перетащить в это окно, а <kbd>Ctrl</kbd>+<kbd>V</kbd> сохраняет то, что в буфере обмена.</p>' +
      `<div class="ar-quick">${QUICK.map(([k, ic, l]) => `<button type="button" class="ar-quick-btn" data-a="add" data-kind="${k}">${icon(ic)}<span>${l}</span></button>`).join('')}</div></div></div><div class="vtrack"><div class="vthumb"></div></div></div>`;
  }
  const kinds = kindCounts(all).map(([k, n]) => `<span class="ar-stat">${icon(KINDS[k].icon)}${countOf(n, k)}</span>`).join('');
  const tags = topTags(all, 14).map(([t, n]) => `<button type="button" class="ar-tag-t ar-cloud" data-a="tag" data-tag="${esc(t)}">#${esc(t)}<i>${n}</i></button>`).join('');
  const sorted = [...shown].sort((a, b) => b.created - a.created);
  const found = searching ? `<p class="ar-ov-found">${shown.length ? `Найдено: ${itemsWord(shown.length)} из ${all.length}` : 'В этой группе ничего не найдено'}</p>` : '';
  return head + '<div class="vbody"><div class="vscroll-area">' +
    `<div class="ar-ov-stats"><span class="ar-stat total">${itemsWord(all.length)}</span>${kinds}</div>` +
    `${tags ? `<div class="ar-ov-tags">${tags}</div>` : ''}${found}` +
    `<div class="ar-cards">${sorted.map((it) => cardHtml(it, words)).join('')}</div>` +
    '</div><div class="vtrack"><div class="vthumb"></div></div></div>';
}

export function hydrateMedia(panel, store) {
  for (const el of panel.querySelectorAll('[data-media]')) {
    const u = store.mediaUrl(el.dataset.media);
    if (u) el.src = u;
  }
}

